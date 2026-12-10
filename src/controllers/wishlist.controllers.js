const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let AddWishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    // collection
    let wishlistCollection = db.collection("Wishlist");
    let productCollection = db.collection("Products");

    let userId = req.user._id;
    let { productId } = req.body;

    if (!productId) {
      return res
        .status(404)
        .send({ success: false, message: "All fields are required " });
    }

    let product = await productCollection.findOne({
      _id: new ObjectId(productId),
    });

    if (!product) {
      return res
        .status(404)
        .send({ success: false, message: "product not found" });
    }

    let existwishlist = await wishlistCollection.findOne({
      userId: new ObjectId(userId),
      productId: new ObjectId(productId),
    });

    if (!existwishlist) {
      let wishlist = {
        userId: new ObjectId(userId),
        productId: new ObjectId(productId),
        addedAt: new Date().toLocaleDateString(),
      };

      let insertWishlist = await wishlistCollection.insertOne(wishlist);

      if (insertWishlist.acknowledged) {
        return res.status(200).send({
          success: true,
          message: "product add to wishlist successfully ",
        });
      }
    } else {
      return res.status(404).send({
        success: false,
        message: "This Product Allready exists.",
      });
    }
  } catch (error) {
    console.log("internel server error", error);
  }
};

let WishhlistGet = async (req, res) => {
  try {
    let db = await MongodbData();

    let userId = req.user._id;

    let cartcollection = db.collection("Wishlist");
    let WhishlistData = await cartcollection
      .aggregate([
        {
          $match: {
            userId: new ObjectId(userId),
          },
        },
        {
          $lookup: {
            from: "Products",
            localField: "productId",
            foreignField: "_id",
            as: "productDetails",
          },
        },
        {
          $unwind: "$productDetails",
        },
        {
          $project: {
            _id: 0,
            productId: "$productId",
            name: "$productDetails.name",
            imgurl: "$productDetails.imgurl",
            price: "$productDetails.price",
          },
        },
      ])
      .toArray();
    return res.status(200).send({
      success: true,
      data: WhishlistData,
    });
  } catch (error) {
    console.log("GetCart Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let AdminWishlistGet = async (req, res) => {
  try {
    let db = await MongodbData();
    let wishlist = await db
      .collection("Wishlist")
      .aggregate([
        { $sort: { _id: -1 } },
        {
          $lookup: {
            from: "Products",
            localField: "productId",
            foreignField: "_id",
            as: "productDetails",
          },
        },
        {
          $unwind: {
            path: "$productDetails",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $lookup: {
            from: "users",
            localField: "userId",
            foreignField: "_id",
            as: "userDetails",
          },
        },
        {
          $unwind: {
            path: "$userDetails",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $project: {
            _id: 1,
            addedAt: 1,
            productId: 1,
            userId: 1,
            productName: "$productDetails.name",
            productImage: "$productDetails.imgurl",
            price: "$productDetails.price",
            customerName: "$userDetails.username",
            customerEmail: "$userDetails.email",
            customerPhone: "$userDetails.phone",
          },
        },
      ])
      .toArray();

    return res.status(200).send({
      success: true,
      message: "All wishlist items retrieved successfully",
      wishlist,
    });
  } catch (error) {
    console.log("Admin Wishlist Error:", error);
    return res.status(500).send({
      success: false,
      message: "Unable to retrieve wishlist items",
    });
  }
};

let RemoveWhishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Wishlist");

    let userId = req.user._id;
    console.log(userId);
    
    let { productId } = req.params;

    console.log(productId);
    

    let result = await collection.deleteOne({
      userId: ObjectId.createFromHexString(userId),
      productId: ObjectId.createFromHexString(productId),
    });

    if (result.deletedCount > 0) {
      return res.send({
        success: true,
        message: "Item removed from wishlist",
      });
    } else {
      return res.status(400).send({
        success: false,
        message: "Item not found in wishlist",
      });
    }
  } catch (error) {
    console.log("Remove Wishlist Error:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let ClearWhishlist = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Wishlist");

    let userId = req.user._id;
    console.log(userId);
    
    

    let result = await collection.deleteMany({
      userId: ObjectId.createFromHexString(userId)});

    if (result.deletedCount > 0) {
      return res.send({
        success: true,
        message: "Item removed from wishlist",
      });
    } else {
      return res.status(400).send({
        success: false,
        message: "Item not found in wishlist",
      });
    }
  } catch (error) {
    console.log("Remove Wishlist Error:", error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};
module.exports = {
  AddWishlist,
  WishhlistGet,
  AdminWishlistGet,
  RemoveWhishlist,
  ClearWhishlist,
};
